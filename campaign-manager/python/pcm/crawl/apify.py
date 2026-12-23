"""Apify over plain REST (requests). Optional and deliberately limited: it is called only when a
token is supplied, only for what our own crawl cannot reach, and never from tests.

The token travels in the Authorization header and is never logged or returned.

Every run fits inside the time limit of the Python step that asked for it (PCM_DEADLINE, set by
src/server/py.ts): a run is shortened to what is left, not started when too little is left, and what it
collected is always read back — so the step returns its results instead of being killed with them.
"""
import os
import threading
import time

from pcm.util import log

API = "https://api.apify.com/v2"
RESERVE_S = 60   # kept back before the step's time limit: stopping the run, reading its results, returning them
MIN_RUN_S = 60   # less time than this left: a paid run could not produce anything, so it is not started
MAX_PARALLEL = max(1, int(os.environ.get("PCM_APIFY_PARALLEL") or 3))
_slots = threading.BoundedSemaphore(MAX_PARALLEL)  # runs at once from one step (the account's memory is shared)


class ApifyError(Exception):
    pass


def seconds_left():
    """Seconds until the app stops this Python step, or None when it set no limit."""
    try:
        return float(os.environ["PCM_DEADLINE"]) - time.time()
    except (KeyError, ValueError):
        return None


def _budget(actor, timeout_s):
    """The run length that still fits inside the step; raises when too little time is left to start one."""
    left = seconds_left()
    if left is None:
        return int(timeout_s)
    fit = int(left - RESERVE_S)
    if fit < MIN_RUN_S:
        raise ApifyError("%s was not started — this step had only %ds left before its time limit" % (actor, max(0, int(left))))
    return min(int(timeout_s), fit)


def run_actor(token, actor, actor_input, timeout_s=240, max_items=300, memory_mb=None):
    """Start an Actor run, wait for it, return its dataset items (list of dicts).

    `actor` is "username/name". Raises ApifyError with a human reason on any failure.
    """
    import requests

    if not token:
        raise ApifyError("no Apify token")
    h = {"Authorization": "Bearer %s" % token, "Content-Type": "application/json"}
    aid = actor.replace("/", "~")
    with _slots:  # waits here while MAX_PARALLEL runs from this step are going
        waited, t_wait = False, time.time()
        while True:
            run_s = _budget(actor, timeout_s)
            params = {"timeout": run_s}
            if memory_mb:
                params["memory"] = int(memory_mb)
            try:
                r = requests.post("%s/acts/%s/runs" % (API, aid), params=params, json=actor_input, headers=h, timeout=30)
            except Exception as e:
                raise ApifyError("could not reach api.apify.com (%s)" % type(e).__name__)
            # The account's memory is taken by other runs: wait for one to finish instead of failing.
            if r.status_code == 402 and "memory" in _msg(r).lower() and time.time() - t_wait < 900:
                if not waited:
                    log("apify %s: the Apify account's memory is in use by other runs — waiting to start" % actor)
                    waited = True
                time.sleep(20)
                continue
            break
        if r.status_code == 401:
            raise ApifyError("Apify rejected the token")
        if r.status_code == 402:
            raise ApifyError("Apify would not start %s: %s" % (actor, _msg(r) or "the account has no credit left"))
        if r.status_code == 403:
            raise ApifyError("the Apify account is not allowed to run %s (rental or permission needed)" % actor)
        if r.status_code == 404:
            raise ApifyError("Apify actor %s was not found" % actor)
        if r.status_code >= 400:
            raise ApifyError("Apify refused to start %s (HTTP %d: %s)" % (actor, r.status_code, _msg(r)))
        if run_s < int(timeout_s):
            log("apify %s: given %ds (not %ds) so it finishes inside this step's time limit" % (actor, run_s, int(timeout_s)))
        run = (r.json() or {}).get("data") or {}
        run_id, ds = run.get("id"), run.get("defaultDatasetId")
        status = run.get("status")
        end = time.time() + run_s + 20
        left = seconds_left()
        if left is not None:  # the start request itself took time: stop waiting early enough to abort and read the results
            end = min(end, time.time() + left - 35)
        while status in ("READY", "RUNNING") and time.time() < end:
            wait = int(max(1, min(25, end - time.time())))
            try:
                g = requests.get("%s/actor-runs/%s" % (API, run_id), params={"waitForFinish": wait}, headers=h, timeout=wait + 15)
                run = (g.json() or {}).get("data") or run
                status = run.get("status")
            except Exception:
                time.sleep(3)
        if status in ("READY", "RUNNING"):
            try:
                requests.post("%s/actor-runs/%s/abort" % (API, run_id), headers=h, timeout=15)
            except Exception:
                pass
            log("apify %s: still running after %ds — aborted, using what it collected" % (actor, run_s))
        elif status not in ("SUCCEEDED", "TIMED-OUT", "ABORTED"):
            raise ApifyError("Apify run of %s ended %s" % (actor, status))
    left = seconds_left()
    try:
        d = requests.get("%s/datasets/%s/items" % (API, ds), params={"clean": "true", "format": "json", "limit": int(max_items)}, headers=h,
                         timeout=60 if left is None else max(5, min(60, left - 15)))
        items = d.json()
    except Exception as e:
        raise ApifyError("could not read the Apify dataset (%s)" % type(e).__name__)
    if not isinstance(items, list):
        raise ApifyError("Apify returned an unexpected dataset shape")
    if status == "TIMED-OUT":
        log("apify %s: reached its %ds limit — using the %d items it collected" % (actor, run_s, len(items)))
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
