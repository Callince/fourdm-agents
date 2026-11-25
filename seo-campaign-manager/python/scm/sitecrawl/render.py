"""Selenium (headless Chrome) rendered pass: one sample URL per template is opened in a real browser so the raw HTML
can be compared with the DOM after JavaScript ran. Read-only: the page is loaded and scrolled, nothing is clicked
or typed. Also records lab timings from the browser's own Performance API.

Every failure is a returned reason (Chrome missing, driver error, timeout, bot wall) — never an exception that
kills the crawl, and never a guessed result.
"""
import os
import time

from scm.util import log

CHROME_PATHS = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
]
PERF_JS = """
const done = arguments[arguments.length - 1];
const out = {lcp: null, cls: null};
try {
  new PerformanceObserver(l => { const e = l.getEntries(); if (e.length) out.lcp = e[e.length - 1].startTime; }).observe({type: 'largest-contentful-paint', buffered: true});
  let cls = 0;
  new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) cls += e.value; out.cls = cls; }).observe({type: 'layout-shift', buffered: true});
  out.cls = 0;
} catch (e) {}
setTimeout(() => {
  const n = performance.getEntriesByType('navigation')[0];
  out.ttfb = n ? n.responseStart : null; out.dcl = n ? n.domContentLoadedEventEnd : null; out.load = n && n.loadEventEnd ? n.loadEventEnd : null;
  const res = performance.getEntriesByType('resource');
  out.requests = res.length; out.transfer_bytes = res.reduce((s, r) => s + (r.transferSize || 0), n ? (n.transferSize || 0) : 0);
  out.script_requests = res.filter(r => r.initiatorType === 'script').length;
  done(out);
}, 500);
"""


def chrome_binary():
    env = os.environ.get("SCM_CHROME")
    if env and os.path.exists(env):
        return env
    for p in CHROME_PATHS:
        if os.path.exists(p):
            return p
    return None


def cached_driver(binary):
    """A chromedriver already downloaded for this Chrome's major version (Selenium's own cache), or None.
    Passing it explicitly skips Selenium Manager's online version lookup, which can stall for minutes when its
    hourly cache has expired and the lookup is slow."""
    import glob
    import subprocess
    try:
        out = subprocess.run([binary, "--version"], capture_output=True, timeout=8).stdout.decode("utf-8", "replace")
        major = [t for t in out.split() if t[:1].isdigit()][0].split(".")[0]
    except Exception:
        return None
    best = None
    for path in glob.glob(os.path.join(os.path.expanduser("~"), ".cache", "selenium", "chromedriver", "*", major + ".*", "chromedriver*")):
        if os.access(path, os.X_OK):
            ver = tuple(int(x) for x in os.path.basename(os.path.dirname(path)).split(".") if x.isdigit())
            if best is None or ver > best[0]:
                best = (ver, path)
    return best[1] if best else None


def open_driver(page_timeout=30):
    """→ (driver, None) or (None, reason)."""
    if os.environ.get("SCM_NO_SELENIUM") == "1":
        return None, "the browser pass is switched off (SCM_NO_SELENIUM=1)"
    binary = chrome_binary()
    if not binary:
        return None, "Chrome is not installed on this machine, so pages could not be rendered"
    try:
        from selenium import webdriver
        from selenium.webdriver.chrome.options import Options
    except Exception as e:
        return None, "Selenium is not importable (%s)" % e
    o = Options()
    o.binary_location = binary
    for a in ("--headless=new", "--disable-gpu", "--no-sandbox", "--window-size=1366,2400", "--disable-dev-shm-usage", "--disable-extensions", "--mute-audio", "--lang=en-IN"):
        o.add_argument(a)
    o.page_load_strategy = "normal"
    last = None
    driver_path = os.environ.get("SCM_CHROMEDRIVER") or cached_driver(binary)
    for attempt in range(2):  # a cold start can fail once when several browsers start at the same moment
        t0 = time.time()
        try:
            if driver_path and attempt == 0:
                from selenium.webdriver.chrome.service import Service
                d = webdriver.Chrome(options=o, service=Service(executable_path=driver_path))
            else:
                d = webdriver.Chrome(options=o)  # Selenium Manager finds or downloads the driver
            d.set_page_load_timeout(page_timeout)
            d.set_script_timeout(10)
            return d, None
        except Exception as e:
            last = e
            log("headless Chrome did not start on attempt %d after %.0fs (%s)" % (attempt + 1, time.time() - t0, str(e).split("\n")[0][:120]))
            time.sleep(2)
    return None, "Chrome could not be started by Selenium (%s)" % str(last).split("\n")[0][:200]


def render_pages(urls, robots_ok=None, budget_s=120, label="site"):
    """Open each URL in headless Chrome. → {"pages": {url: {record, lab}}, "error": reason|None, "notes": [...]}
    `robots_ok(url) -> bool` lets the caller apply the robots.txt it already parsed."""
    from scm.sitecrawl.parse import parse_html

    out = {"pages": {}, "error": None, "notes": []}
    if not urls:
        return out
    from scm.fastcrawl import open_chrome
    # "normal" load and images on: this pass also measures how the page loads, so it must load like a visitor's browser.
    driver, err = open_chrome(page_timeout=30, load="normal", images=True, script_timeout=10)
    if not driver:
        out["error"] = err
        return out
    t0 = time.time()
    try:
        for i, u in enumerate(urls):
            if time.time() - t0 > budget_s and out["pages"]:
                out["notes"].append("the browser pass stopped at its %ds budget with %d of %d templates rendered" % (budget_s, len(out["pages"]), len(urls)))
                break
            if robots_ok and not robots_ok(u):
                out["notes"].append("robots.txt disallows %s — not opened in the browser" % u)
                continue
            try:
                driver.get(u)
                time.sleep(1.2)
                driver.execute_script("window.scrollTo(0, document.body ? document.body.scrollHeight : 0)")
                time.sleep(0.8)
                try:
                    lab = driver.execute_async_script(PERF_JS)
                except Exception:
                    lab = None
                html = driver.page_source or ""
            except Exception as e:
                out["notes"].append("the browser could not render %s (%s)" % (u, type(e).__name__))
                continue
            rec = parse_html(html, u, 200, {})
            out["pages"][u] = {"record": rec, "lab": lab}
            log("%s: browser-rendered %d/%d templates" % (label, len(out["pages"]), len(urls)))
    finally:
        try:
            driver.quit()
        except Exception:
            pass
    if not out["pages"] and not out["error"]:
        out["error"] = "the browser opened but no page could be rendered"
    return out
