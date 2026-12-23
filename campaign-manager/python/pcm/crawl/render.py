"""Selenium (headless Chrome) — used only when the static crawl cannot see the page copy
(client-rendered sites) or for public ad libraries that are JavaScript applications.

Every failure mode is a returned reason, never an exception that kills the crawl: Chrome missing,
driver unavailable, page timeout, bot wall.
"""
import os
import threading
import time

from pcm.util import log

_live = set()  # browsers render_site has open, so a step at its time limit can close them (close_all)

CHROME_PATHS = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
]


def chrome_binary():
    env = os.environ.get("PCM_CHROME")
    if env and os.path.exists(env):
        return env
    for p in CHROME_PATHS:
        if os.path.exists(p):
            return p
    return None


def open_driver(page_timeout=25):
    """→ (driver, None) or (None, reason)."""
    if os.environ.get("PCM_NO_SELENIUM") == "1":
        return None, "Selenium is switched off (PCM_NO_SELENIUM=1)"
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
        r = requests.get("%s://%s/robots.txt" % (p.scheme, p.netloc), timeout=8, headers={"User-Agent": "Mozilla/5.0 (compatible; CampaignManagerBot/1.0)"})
        if r.status_code >= 400:
            return True
        rp = robotparser.RobotFileParser()
        rp.parse(r.text.splitlines())
        return rp.can_fetch(user_agent, url) and rp.can_fetch("CampaignManagerBot", url)
    except Exception:
        return True


def _quit(driver):
    try:
        driver.quit()
    except Exception:
        pass


def close_all(wait_s=10):
    """Close every browser render_site has open — the step is at its time limit. Never waits more than wait_s per browser:
    a browser that does not quit in that time has its driver process killed."""
    for d in list(_live):
        t = threading.Thread(target=_quit, args=(d,), daemon=True)
        t.start()
        t.join(wait_s)
        if t.is_alive():
            try:
                d.service.process.kill()
            except Exception:
                pass


def render_site(urls, max_pages=8, budget_s=60, label="site", stop=None):
    """Open the seed URLs in a real browser, then the highest-value internal links found on them.
    `stop` (epoch seconds): no page is started after it, whatever the budget.
    → {"pages": [parsed…], "error": reason|None, "notes": [...]}"""
    from pcm.crawl.parse import parse_page, looks_blocked, norm_url, page_kind, KIND_PRIORITY, SKIP_EXT

    driver, err = open_driver()
    if not driver:
        return {"pages": [], "error": err, "notes": []}
    _live.add(driver)
    t0 = time.time()  # the budget starts once the browser is up (a cold driver start can take a minute)
    late = lambda: stop is not None and time.time() >= stop  # noqa: E731
    # fetch the URL exactly as given (a trailing slash matters to relative assets); de-duplicate on the normalised form
    pages, notes, seen, queue = [], [], set(), [(0, 0, u) for u in urls if u]
    try:
        while queue and len(pages) < max_pages and (time.time() - t0 < budget_s or not seen) and not late():
            queue.sort()
            _, depth, u = queue.pop(0)
            key = norm_url(u) or u
            if key in seen:
                continue
            seen.add(key)
            if not robots_allows(u):
                notes.append("robots.txt disallows %s — not opened" % u)
                continue
            if late():
                break
            try:
                driver.get(u)
                time.sleep(1.8)
                driver.execute_script("window.scrollTo(0, document.body.scrollHeight/2)")
                time.sleep(0.6)
                html = driver.page_source or ""
            except Exception as e:
                notes.append("browser render failed for %s (%s)" % (u, type(e).__name__))
                continue
            if looks_blocked(html) and len(html) < 60000:
                notes.append("%s answered with a bot/captcha wall — not bypassed" % u)
                continue
            page = parse_page(html, driver.current_url or u, 200, depth)
            page["requested_url"] = u
            page["seed"] = depth == 0
            page["rendered"] = True
            pages.append(page)
            log("%s: browser-rendered %d/%d pages" % (label, len(pages), max_pages))
            if depth < 1:
                for l in page["internal_links"]:
                    lu = l["url"]
                    if (norm_url(lu) or lu) not in seen and not SKIP_EXT.search(lu):
                        queue.append((KIND_PRIORITY.get(page_kind(lu, l.get("text") or ""), 3) + 1, depth + 1, lu))
    finally:
        _live.discard(driver)
        _quit(driver)
    if late() and queue and len(pages) < max_pages:
        notes.append("%s: the browser stopped at this step's time limit with %d page(s) read" % (label, len(pages)))
    return {"pages": pages, "error": None if pages else "the browser opened but no page could be read", "notes": notes}
