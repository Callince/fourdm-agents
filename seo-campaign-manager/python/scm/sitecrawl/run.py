"""Orchestration of a live crawl: robots.txt + sitemaps (requests) → Scrapy subprocess → assemble → Selenium render
pass on one sample URL per template. Whatever could not be read is returned in `gaps`; nothing is filled in.
"""
import json
import os
import subprocess
import sys
import threading
import time

from scm.util import log
from scm.sitecrawl.parse import norm_url, in_scope, registrable, render_diff, parse_html
from scm.sitecrawl.robots import parse_robots, parse_sitemap, robots_allows
from scm.sitecrawl.assemble import assemble, to_row
from scm.sitecrawl.spider import USER_AGENT

HERE = os.path.dirname(os.path.abspath(__file__))
PYROOT = os.path.dirname(os.path.dirname(HERE))


def _get(url, timeout=12, max_bytes=12 * 1024 * 1024):
    """Polite GET. → (status|None, bytes, headers, error)"""
    import requests
    from scm.fastcrawl import PAGE_HEADERS, host_turn
    try:
        host_turn(url)
        r = requests.get(url, timeout=timeout, headers=dict(PAGE_HEADERS, **{"User-Agent": USER_AGENT}), stream=True, allow_redirects=True)
        body = b""
        for chunk in r.iter_content(65536):
            body += chunk
            if len(body) > max_bytes:
                break
        return r.status_code, body, dict(r.headers), None
    except Exception as e:
        return None, b"", {}, type(e).__name__


def read_site_files(start_url, max_sitemaps=12, max_urls=50000):
    """robots.txt and every sitemap it (or the default location) points to."""
    from urllib.parse import urlparse
    p = urlparse(start_url)
    root = "%s://%s" % (p.scheme, p.netloc)
    info = {"robots_url": root + "/robots.txt", "robots_status": None, "robots_txt": "", "robots": parse_robots(""), "sitemaps": [], "sitemap_urls": [], "sitemap_lastmod": {}, "notes": []}
    st, body, _h, err = _get(root + "/robots.txt")
    info["robots_status"] = st
    if err:
        info["notes"].append("robots.txt could not be fetched (%s)" % err)
    elif st == 200:
        info["robots_txt"] = body.decode("utf-8", "replace")[:20000]
        info["robots"] = parse_robots(info["robots_txt"])
    queue = list(info["robots"]["sitemaps"]) or [root + "/sitemap.xml", root + "/sitemap_index.xml"]
    declared = bool(info["robots"]["sitemaps"])
    seen = set()
    while queue and len(seen) < max_sitemaps:
        sm = queue.pop(0)
        if sm in seen:
            continue
        seen.add(sm)
        st, body, _h, err = _get(sm, timeout=20)
        entry = {"url": sm, "status": st, "kind": None, "urls": 0, "declared_in_robots": declared and sm in info["robots"]["sitemaps"], "error": err}
        if st == 200:
            parsed = parse_sitemap(body)
            entry["kind"], entry["error"] = parsed["kind"], parsed["error"]
            entry["urls"] = len(parsed["urls"])
            queue.extend(parsed["sitemaps"])
            for u in parsed["urls"]:
                n = norm_url(u["loc"])
                if n and len(info["sitemap_urls"]) < max_urls:
                    info["sitemap_urls"].append(n)
                    if u.get("lastmod"):
                        info["sitemap_lastmod"][n] = u["lastmod"][:25]
        if st == 200 or declared or len(seen) == 1:
            info["sitemaps"].append(entry)
    info["sitemap_urls"] = sorted(set(info["sitemap_urls"]))
    return info


def _spider(cfg, budget_s):
    """Scrapy in a child process. Always returns what was read: a crawl that has to be stopped is partial, never lost.
    → (data|None, error|None)"""
    from scm.fastcrawl import run_spider

    def recover(sp):
        recs = sp.get("record") or []
        own = sum(1 for r in recs if r.get("is_own", True) and r.get("status") == 200)
        return {"records": recs, "failures": (sp.get("failure") or [])[:200], "stats": {"finish_reason": "stopped_with_pages_kept", "own_pages": own}}
    data, err, _partial = run_spider("scm.sitecrawl.spider", cfg, budget_s, recover)
    return data, err


def dedupe(records):
    """One record per URL: a parsed 200 page beats a redirect hop, which beats a failed fetch."""
    best = {}
    def rank(r):
        return (3 if r.get("status") == 200 and not r.get("non_html") else 2 if r.get("status") and not r.get("redirect_to") else 1 if r.get("redirect_to") else 0)
    for r in records:
        if not r.get("url"):
            continue
        k = r["url"].rstrip("/")
        if k not in best or rank(r) > rank(best[k]):
            best[k] = r
    return list(best.values())


def pick_render_samples(records, limit):
    """One sample URL per template, largest templates first; the sample is the template's most-linked page."""
    by_t = {}
    for r in records:
        if r.get("is_own", True) and r.get("status") == 200 and not r.get("non_html") and r.get("template"):
            by_t.setdefault(r["template"], []).append(r)
    order = sorted(by_t.items(), key=lambda kv: (-len(kv[1]), kv[0]))
    return [sorted(v, key=lambda r: (-(r.get("inlinks") or 0), r["url"]))[0]["url"] for _t, v in order[:limit]], len(order)


def apply_render(records, rendered):
    n = 0
    by_url = {r["url"]: r for r in records}
    for u, got in (rendered or {}).items():
        r = by_url.get(u)
        if not r:
            continue
        r["render_diff"] = render_diff(r, got["record"])
        if got.get("lab"):
            r["lab"] = got["lab"]
        n += 1
    return n


def crawl(inp):
    start_url = norm_url(inp.get("start_url") or "")
    if not start_url:
        raise ValueError("start_url is required")
    scope = inp.get("scope") or "domain"
    max_pages = int(inp.get("max_pages") or 300)
    budget = int(inp.get("budget_s") or 240)
    label = inp.get("label") or registrable(start_url)
    gaps, notes = [], []
    t0 = time.time()
    log("%s: reading robots.txt and the XML sitemap" % label)
    site = read_site_files(start_url)
    notes.extend(site.pop("notes"))
    if site["robots_status"] != 200:
        notes.append("robots.txt answered %s." % (site["robots_status"] if site["robots_status"] else "nothing"))
    sm_in_scope = [u for u in site["sitemap_urls"] if in_scope(u, start_url, scope)]
    log("%s: robots.txt %s, %d sitemap file(s), %d sitemap URL(s) in scope; crawling up to %d pages (cap for this depth setting)" % (label, site["robots_status"], len(site["sitemaps"]), len(sm_in_scope), max_pages))
    comp = [{"url": c["url"], "keywords": c.get("keywords") or []} for c in inp.get("competitor_urls") or [] if c.get("url")]
    try:
        crawl_delay = max(0.0, min(10.0, float(site["robots"].get("crawl_delay") or 0)))
    except Exception:
        crawl_delay = 0.0
    if crawl_delay:
        log("%s: robots.txt asks for %.1fs between requests — the crawl keeps to that" % (label, crawl_delay))
    data, err = _spider({"start_url": start_url, "scope": scope, "max_pages": max_pages, "budget_s": budget, "label": label, "min_delay": crawl_delay,
                         "priority_urls": inp.get("priority_urls") or [], "sitemap_urls": sm_in_scope[: max_pages * 2], "extra_urls": comp}, budget)
    if err:
        gaps.append("The crawl of %s did not finish: %s." % (label, err))
        data = {"records": [], "failures": [], "stats": {}}
    stats = data.get("stats") or {}
    records = dedupe(data.get("records") or [])
    for f in data.get("failures") or []:
        if f.get("seed"):
            gaps.append("%s was not read — %s." % (f["url"], f["reason"]))
    own_ok = [r for r in records if r.get("is_own", True) and r.get("status") == 200]
    blocked = stats.get("status_403", 0) + stats.get("status_429", 0)
    if not own_ok:
        gaps.append("No page of %s could be read%s. The technical findings below are limited to robots.txt and the sitemap." % (label, " — the server refused the crawler (%d × HTTP 403/429)" % blocked if blocked else ""))
    elif blocked > max(3, len(own_ok) * 0.2):
        gaps.append("The server refused %d request(s) with HTTP 403/429, so the crawl of %s is partial (%d pages read)." % (blocked, label, len(own_ok)))
    if stats.get("finish_reason") in ("closespider_timeout", "stopped_with_pages_kept"):
        notes.append("The crawl used its full %d seconds and was closed with %d pages read — every page read is kept and assessed; pages not reached are not." % (budget, len(own_ok)))
    if stats.get("capped"):
        notes.append("The crawl stopped at the %d-page cap for the '%s' depth setting; the site has more pages than were read." % (max_pages, inp.get("depth") or "standard"))
    if stats.get("frontier_capped"):
        gaps.append("%d link(s) found on the site were never queued to be read (crawl frontier limit) — broken-link and orphan-page checks cannot see those pages." % stats["frontier_capped"])
    comp_ok = [r for r in records if not r.get("is_own", True) and r.get("status") == 200]
    comp_fail = [f for f in data.get("failures") or [] if not f.get("own", True)]
    if comp:
        notes.append("Competitor pages: %d of %d ranking URLs read%s." % (len(comp_ok), len(comp), (" (%d refused by robots.txt or the server — not bypassed)" % len(comp_fail)) if comp_fail else ""))
    records, summary = assemble(records, start_url, site["robots"], sm_in_scope)
    crawled = set(r["url"].rstrip("/") for r in records if r.get("is_own", True))
    summary["in_sitemap_not_crawled"] = len([u for u in sm_in_scope if u.rstrip("/") not in crawled])

    rendered_n, render_note = 0, None
    if inp.get("render", True) and own_ok:
        limit = int(inp.get("render_max") or 8)
        samples, n_templates = pick_render_samples(records, limit)
        log("%s: %d templates found; opening %d sample page(s) in headless Chrome" % (label, n_templates, len(samples)))
        res = render_pages_safe(samples, site["robots"], int(inp.get("render_budget_s") or 120), label)
        rendered_n = apply_render(records, res["pages"])
        notes.extend(res["notes"])
        if res["error"]:
            render_note = res["error"]
            gaps.append("JavaScript rendering was not checked: %s." % res["error"])
        elif n_templates > len(samples):
            notes.append("%d of %d templates were rendered (the largest ones); the rest were not opened in the browser." % (len(samples), n_templates))
    summary.update({"rendered": rendered_n, "render_error": render_note, "capped": bool(stats.get("capped")), "max_pages": max_pages, "elapsed_s": round(time.time() - t0, 1),
                    "method": "scrapy" + (" + selenium (headless Chrome)" if rendered_n else ""), "stats": stats, "skipped_param_urls": stats.get("skipped_params", 0)})
    log("%s: crawl finished — %d pages, %d rendered, %.0fs" % (label, len(own_ok), rendered_n, time.time() - t0))
    host = registrable(start_url)
    return {"site": host, "start_url": start_url, "rows": [to_row(r, host if r.get("is_own", True) else registrable(r["url"])) for r in records],
            "site_info": dict({k: site[k] for k in ("robots_url", "robots_status", "robots_txt", "robots", "sitemaps")}, sitemap_urls=sm_in_scope[:5000], sitemap_url_count=len(sm_in_scope)),
            "summary": summary, "gaps": gaps, "notes": notes}


def render_pages_safe(urls, robots, budget_s, label):
    from scm.sitecrawl.render import render_pages
    try:
        return render_pages(urls, lambda u: robots_allows(robots, u), budget_s, label)
    except Exception as e:
        return {"pages": {}, "error": "the browser pass failed (%s)" % type(e).__name__, "notes": []}


def fetch_pages(inp):
    """Fetch specific public pages (competitor pages that rank for target keywords). robots.txt obeyed per host."""
    urls = [u for u in inp.get("urls") or [] if u.get("url")]
    if not urls:
        return {"rows": [], "gaps": [], "notes": []}
    data, err = _spider({"start_url": "", "max_pages": 0, "budget_s": int(inp.get("budget_s") or 90), "label": "competitor pages", "extra_urls": urls}, int(inp.get("budget_s") or 90))
    if err:
        return {"rows": [], "gaps": ["Competitor pages could not be read: %s." % err], "notes": []}
    recs = [r for r in dedupe(data["records"]) if not r.get("is_own", True)]
    for r in recs:
        r["is_own"] = False
    recs, _ = assemble(recs, "", None, None)
    fails = [f for f in data.get("failures") or []]
    return {"rows": [to_row(r, registrable(r["url"])) for r in recs if r.get("status") == 200],
            "gaps": ["%d competitor page(s) were not read (%s) — not bypassed." % (len(fails), "; ".join(sorted(set(f["reason"] for f in fails))[:3]))] if fails else [],
            "notes": ["%d of %d competitor pages read." % (len([r for r in recs if r.get("status") == 200]), len(urls))]}


def quick(inp):
    """Light re-check for the tracking tick: robots.txt, the sitemap and a handful of priority pages (GET, parsed)."""
    start_url = norm_url(inp.get("start_url") or "")
    if not start_url:
        raise ValueError("start_url is required")
    site = read_site_files(start_url, max_sitemaps=4, max_urls=20000)
    pages = []
    for u in [start_url] + [norm_url(x) for x in (inp.get("urls") or [])][:15]:
        if not u or any(p["url"] == u for p in pages):
            continue
        if not robots_allows(site["robots"], u):
            pages.append({"url": u, "status": None, "blocked_by_robots": True})
            continue
        t = time.time()
        st, body, headers, err = _get(u, timeout=15, max_bytes=4 * 1024 * 1024)
        ms = int((time.time() - t) * 1000)
        if st is None:
            pages.append({"url": u, "status": None, "error": err, "load_ms": ms})
            continue
        rec = parse_html(body.decode("utf-8", "replace"), u, st, headers) if "html" in (headers.get("Content-Type") or headers.get("content-type") or "html").lower() else {"url": u, "status": st}
        pages.append({"url": u, "status": st, "load_ms": ms, "title": rec.get("title", ""), "meta_description": rec.get("meta_description", ""), "h1": rec.get("h1", ""), "canonical": rec.get("canonical", ""),
                      "noindex": bool(rec.get("noindex")), "robots": rec.get("robots", ""), "word_count": rec.get("word_count"), "schema_types": rec.get("schema_types") or []})
    return {"robots_status": site["robots_status"], "robots_txt": site["robots_txt"], "robots_errors": site["robots"]["errors"], "sitemaps": site["sitemaps"],
            "sitemap_url_count": len(site["sitemap_urls"]), "pages": pages, "notes": site["notes"]}
