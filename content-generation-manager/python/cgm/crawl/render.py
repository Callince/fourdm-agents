"""Selenium (headless Chrome) — used only when the static crawl cannot see the page copy
(client-rendered sites) or for public ad libraries that are JavaScript applications.

Every failure mode is a returned reason, never an exception that kills the crawl: Chrome missing,
driver unavailable, page timeout, bot wall.
"""
import os
import time

from cgm.util import log

CHROME_PATHS = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
]


def chrome_binary():
    env = os.environ.get("CGM_CHROME")
    if env and os.path.exists(env):
        return env
    for p in CHROME_PATHS:
        if os.path.exists(p):
            return p
    return None


def open_driver(page_timeout=25):
    """→ (driver, None) or (None, reason)."""
    if os.environ.get("CGM_NO_SELENIUM") == "1":
        return None, "Selenium is switched off (CGM_NO_SELENIUM=1)"
    binary = chrome_binary()
    if not binary:
        return None, "Chrome is not installed on this machine, so JavaScript-rendered pages could not be opened"
    try:
        from selenium import webdriver
        from selenium.webdriver.chrome.options import Options
    except Exception as e:
        return None, "Selenium is not importable (%s)" % e
    o = Options()
    o.binary_location = binary
    for a in ("--headless=new", "--disable-gpu", "--no-sandbox", "--window-size=1366,2400", "--disable-dev-shm-usage",
              "--blink-settings=imagesEnabled=false", "--disable-extensions", "--mute-audio", "--lang=en-IN"):
        o.add_argument(a)
    o.page_load_strategy = "eager"
    try:
        d = webdriver.Chrome(options=o)
        d.set_page_load_timeout(page_timeout)
        d.set_script_timeout(15)
        return d, None
    except Exception as e:
        return None, "Chrome could not be started by Selenium (%s)" % str(e).split("\n")[0][:200]


def robots_allows(url, user_agent="*"):
    """robots.txt check for the browser path (Scrapy does its own). Unreachable robots.txt = allowed."""
    from urllib import robotparser
    from urllib.parse import urlparse
    try:
        import requests
        p = urlparse(url)
        r = requests.get("%s://%s/robots.txt" % (p.scheme, p.netloc), timeout=8, headers={"User-Agent": __import__("cgm.fastcrawl", fromlist=["USER_AGENT"]).USER_AGENT})
        if r.status_code >= 400:
            return True
        rp = robotparser.RobotFileParser()
        rp.parse(r.text.splitlines())
        return rp.can_fetch(user_agent, url) and rp.can_fetch("CampaignManagerBot", url)
    except Exception:
        return True


WINDOWS = 2   # browser windows reading the site side by side, each pausing like a person between its pages


def render_site(urls, max_pages=8, budget_s=60, label="site"):
    """Open the seed URLs in a real browser, then the highest-value internal links found on them. Up to WINDOWS
    windows share the list; each reads a page as soon as it has rendered and pauses like a person before its next.
    → {"pages": [parsed…], "error": reason|None, "notes": [...]}"""
    import random
    import threading
    from cgm.crawl.parse import parse_page, looks_blocked, norm_url, page_kind, KIND_PRIORITY, SKIP_EXT

    from cgm.fastcrawl import open_chrome, wait_rendered, robots_allows as robots_ok
    # fetch the URL exactly as given (a trailing slash matters to relative assets); de-duplicate on the normalised form
    pages, notes, seen, queue = [], [], set(), [(0, 0, u) for u in urls if u]
    lock = threading.Lock()
    state = {"t0": None, "busy": 0}
    errors = []

    def next_url():
        """→ (depth, url) to open next, or None when the pages, the budget or the list are used up. While another
        window is still reading a page whose links may join the list, wait for it instead of giving up."""
        while True:
            with lock:
                # the budget starts once a browser is up (a cold driver start can take a minute)
                if len(pages) >= max_pages or (state["t0"] is not None and time.time() - state["t0"] >= budget_s and seen):
                    return None
                while queue:
                    queue.sort()
                    _, depth, u = queue.pop(0)
                    key = norm_url(u) or u
                    if key in seen:
                        continue
                    seen.add(key)
                    state["busy"] += 1
                    return depth, u
                if not state["busy"]:
                    return None
            time.sleep(0.2)

    def read(driver, depth, u):
        if not robots_ok(u):
            with lock:
                notes.append("robots.txt disallows %s — not opened" % u)
            return
        try:
            driver.get(u)
            wait_rendered(driver, max_s=6.0)  # returns the moment the page stops changing
            driver.execute_script("window.scrollTo(0, document.body ? document.body.scrollHeight/2 : 0)")
            wait_rendered(driver, max_s=2.5)  # content that loads on scroll
            html = driver.page_source or ""
            final = driver.current_url or u
        except Exception as e:
            with lock:
                notes.append("browser render failed for %s (%s)" % (u, type(e).__name__))
            return
        if looks_blocked(html) and len(html) < 60000:
            with lock:
                notes.append("%s answered with a bot/captcha wall — not bypassed" % u)
            return
        page = parse_page(html, final, 200, depth)
        page["requested_url"] = u
        page["seed"] = depth == 0
        page["rendered"] = True
        with lock:
            if len(pages) >= max_pages:
                return
            pages.append(page)
            log("%s: browser-rendered %d/%d pages" % (label, len(pages), max_pages))
            if depth < 1:
                for l in page["internal_links"]:
                    lu = l["url"]
                    if (norm_url(lu) or lu) not in seen and not SKIP_EXT.search(lu):
                        queue.append((KIND_PRIORITY.get(page_kind(lu, l.get("text") or ""), 3) + 1, depth + 1, lu))

    def worker(n):
        if n:
            time.sleep(random.uniform(1.0, 2.5))   # the second window opens a little after the first, not at the same instant
            with lock:
                if not queue and not state["busy"] and state["t0"] is not None:
                    return   # the first window has already finished: no second browser is needed
        driver, err = open_chrome(page_timeout=25, load="eager")
        if not driver:
            with lock:
                errors.append(err)
            return
        with lock:
            if state["t0"] is None:
                state["t0"] = time.time()
        opened = 0
        try:
            while True:
                got = next_url()
                if got is None:
                    return
                try:
                    if opened:
                        time.sleep(random.uniform(0.8, 2.0))   # a person's pause before this window opens its next page
                    opened += 1
                    read(driver, got[0], got[1])
                finally:
                    with lock:
                        state["busy"] -= 1
        finally:
            try:
                driver.quit()
            except Exception:
                pass

    threads = [threading.Thread(target=worker, args=(n,), daemon=True) for n in range(max(1, min(WINDOWS, max_pages)))]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    if not pages and errors and len(errors) == len(threads):
        return {"pages": [], "error": errors[0], "notes": notes}
    return {"pages": pages, "error": None if pages else "the browser opened but no page could be read", "notes": notes}
