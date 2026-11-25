"""Apify over plain REST (requests). Optional and deliberately limited: it is called only when a
token is supplied, only for what our own crawl cannot reach, and never from tests.

The token travels in the Authorization header and is never logged or returned.
"""
import time

from pcm.util import log

API = "https://api.apify.com/v2"


class ApifyError(Exception):
    pass


def run_actor(token, actor, actor_input, timeout_s=240, max_items=300, memory_mb=None):
    """Start an Actor run, wait for it, return its dataset items (list of dicts).

    `actor` is "username/name". Raises ApifyError with a human reason on any failure.
    """
    import requests

    if not token:
        raise ApifyError("no Apify token")
    h = {"Authorization": "Bearer %s" % token, "Content-Type": "application/json"}
    aid = actor.replace("/", "~")
    params = {"timeout": int(timeout_s)}
    if memory_mb:
        params["memory"] = int(memory_mb)
    try:
        r = requests.post("%s/acts/%s/runs" % (API, aid), params=params, json=actor_input, headers=h, timeout=30)
    except Exception as e:
        raise ApifyError("could not reach api.apify.com (%s)" % type(e).__name__)
    if r.status_code == 401:
        raise ApifyError("Apify rejected the token")
    if r.status_code == 402:
        raise ApifyError("the Apify account has no credit left for %s" % actor)
    if r.status_code == 403:
        raise ApifyError("the Apify account is not allowed to run %s (rental or permission needed)" % actor)
    if r.status_code == 404:
        raise ApifyError("Apify actor %s was not found" % actor)
    if r.status_code >= 400:
        raise ApifyError("Apify refused to start %s (HTTP %d: %s)" % (actor, r.status_code, _msg(r)))
    run = (r.json() or {}).get("data") or {}
    run_id, ds = run.get("id"), run.get("defaultDatasetId")
    t0, status = time.time(), run.get("status")
    while status in ("READY", "RUNNING") and time.time() - t0 < timeout_s + 20:
        try:
            g = requests.get("%s/actor-runs/%s" % (API, run_id), params={"waitForFinish": 25}, headers=h, timeout=40)
            run = (g.json() or {}).get("data") or run
            status = run.get("status")
        except Exception:
            time.sleep(3)
    if status in ("READY", "RUNNING"):
        try:
            requests.post("%s/actor-runs/%s/abort" % (API, run_id), headers=h, timeout=15)
        except Exception:
            pass
        log("apify %s: still running after %ds — aborted, using what it collected" % (actor, timeout_s))
    elif status not in ("SUCCEEDED", "TIMED-OUT", "ABORTED"):
        raise ApifyError("Apify run of %s ended %s" % (actor, status))
    try:
        d = requests.get("%s/datasets/%s/items" % (API, ds), params={"clean": "true", "format": "json", "limit": int(max_items)}, headers=h, timeout=60)
        items = d.json()
    except Exception as e:
        raise ApifyError("could not read the Apify dataset (%s)" % type(e).__name__)
    if not isinstance(items, list):
        raise ApifyError("Apify returned an unexpected dataset shape")
    return [i for i in items if isinstance(i, dict)]


def _msg(r):
    try:
        return str(((r.json() or {}).get("error") or {}).get("message") or "")[:160]
    except Exception:
        return ""


def crawl_site_via_apify(token, urls, max_pages=12, timeout_s=180):
    """Last-resort site read through apify/website-content-crawler (headless browser + proxy).
    Returns parsed pages in the same shape as our own crawler."""
    from pcm.crawl.parse import parse_page

    items = run_actor(token, "apify/website-content-crawler", {
        "startUrls": [{"url": u} for u in urls if u],
        "crawlerType": "playwright:adaptive",
        "maxCrawlPages": int(max_pages),
        "maxCrawlDepth": 2,
        "respectRobotsTxtFile": True,
        "saveHtml": True,
        "saveMarkdown": False,
        "removeCookieWarnings": True,
        "proxyConfiguration": {"useApifyProxy": True},
    }, timeout_s=timeout_s, max_items=max_pages)
    pages = []
    for it in items:
        html = it.get("html") or ""
        url = it.get("url") or (it.get("crawl") or {}).get("loadedUrl") or ""
        if not url:
            continue
        if html:
            p = parse_page(html, url, 200, (it.get("crawl") or {}).get("depth") or 0)
        else:  # text only — keep what there is, mark the rest absent
            md = it.get("metadata") or {}
            p = parse_page("<html><head><title>%s</title></head><body><main>%s</main></body></html>" % (md.get("title") or "", (it.get("text") or "")), url)
            p["meta_description"] = (md.get("description") or "")[:320]
        p["requested_url"] = url
        p["seed"] = url.rstrip("/") in [u.rstrip("/") for u in urls if u]
        p["rendered"] = True
        pages.append(p)
    return pages
