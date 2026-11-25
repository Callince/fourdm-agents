#!/usr/bin/env python3
"""
The Brain — companion scraping service.

A small HTTP service the Node app calls to crawl pages the managed Apify layer is
not the right tool for: deep single-domain sweeps, and pages the user is allowed to
scrape directly. It complements Apify (which keeps the anti-bot open web) rather
than replacing it.

Three engines, each used where it is strongest:

  httpx       fast single-page fetch of static HTML — the default, milliseconds.
  Playwright  a real headless Chromium for JavaScript-rendered pages, on request.
  Scrapy      a proper BFS spider for deep same-domain crawls, run as a short-lived
              subprocess (one process per crawl, so Twisted's reactor is never reused).

Every page is reduced to clean main text with trafilatura — boilerplate, nav and
ads stripped — because the point is robust, high-signal input for the LLMs, not raw
HTML. Nothing here decides WHAT to crawl; the Node research pass does that and calls
in. This service just fetches well and fast.

Run:  python3 service.py            (defaults to port 4791)
Deps: see requirements.txt          (playwright also needs: playwright install chromium)
"""
import asyncio
import json
import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlparse

HERE = Path(__file__).resolve().parent
PORT = int(os.environ.get("SCRAPER_PORT", "4791"))
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")

# --- soft dependency imports: the service still starts and reports what is missing,
#     so the Node side can degrade gracefully instead of getting a dead port. ---
MISSING = []
try:
    import httpx
except Exception:
    httpx = None; MISSING.append("httpx")
try:
    import trafilatura
except Exception:
    trafilatura = None; MISSING.append("trafilatura")
try:
    from fastapi import FastAPI, Body
    from fastapi.responses import JSONResponse
    import uvicorn
except Exception:
    FastAPI = None; MISSING.append("fastapi/uvicorn")
# Playwright and Scrapy are checked at call time — they are optional per-request.


def extract(html: str, url: str) -> dict:
    """HTML -> {title, text, links} using trafilatura for main-content extraction."""
    title, text = "", ""
    if trafilatura and html:
        try:
            text = trafilatura.extract(
                html, include_links=False, include_comments=False,
                favor_recall=True, url=url) or ""
        except Exception:
            text = ""
        try:
            md = trafilatura.metadata.extract_metadata(html)
            if md and md.title:
                title = md.title
        except Exception:
            pass
    if not text and html:
        # Last-resort strip so a page without a clean main-content still returns text.
        import re
        text = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", html, flags=re.S | re.I)
        text = re.sub(r"<[^>]+>", " ", text)
        text = re.sub(r"\s+", " ", text).strip()
    return {"title": title[:300], "text": text[:60000], "chars": len(text)}


async def fetch_static(url: str, timeout: float = 15.0) -> dict:
    """Fast path: plain HTTP GET, no browser."""
    if not httpx:
        return {"url": url, "error": "httpx not installed", "text": ""}
    try:
        async with httpx.AsyncClient(follow_redirects=True, timeout=timeout,
                                     headers={"User-Agent": UA}) as c:
            r = await c.get(url)
            data = extract(r.text, url)
            return {"url": str(r.url), "status": r.status_code, **data}
    except Exception as e:
        return {"url": url, "error": str(e)[:200], "text": ""}


async def fetch_rendered(url: str, timeout: float = 30.0) -> dict:
    """JS path: real Chromium via Playwright, for pages that need rendering."""
    try:
        from playwright.async_api import async_playwright
    except Exception:
        return {"url": url, "error": "playwright not installed", "text": ""}
    try:
        async with async_playwright() as p:
            browser = await p.chromium.launch(headless=True)
            page = await browser.new_page(user_agent=UA)
            await page.goto(url, wait_until="networkidle", timeout=timeout * 1000)
            html = await page.content()
            await browser.close()
            data = extract(html, url)
            return {"url": url, "status": 200, "rendered": True, **data}
    except Exception as e:
        return {"url": url, "error": str(e)[:200], "text": "", "rendered": True}


async def fetch_many(urls: list, render: bool = False, concurrency: int = 8) -> list:
    """Fetch a list of URLs in parallel — this is where 'fast' comes from."""
    sem = asyncio.Semaphore(concurrency)
    fn = fetch_rendered if render else fetch_static

    async def one(u):
        async with sem:
            return await fn(u)

    return await asyncio.gather(*[one(u) for u in urls])


def crawl_domain(url: str, max_pages: int = 25, max_depth: int = 2,
                 same_domain: bool = True) -> dict:
    """
    Deep same-domain BFS crawl via a Scrapy spider, run as a subprocess so Twisted's
    reactor is fresh each time. Returns aggregated clean text per page.
    """
    spider = HERE / "spider.py"
    if not spider.exists():
        return {"error": "spider.py missing", "pages": []}
    try:
        proc = subprocess.run(
            [sys.executable, str(spider), url,
             str(max_pages), str(max_depth), "1" if same_domain else "0"],
            capture_output=True, text=True, timeout=180)
    except subprocess.TimeoutExpired:
        return {"error": "crawl timed out (180s)", "pages": []}
    except Exception as e:
        return {"error": str(e)[:200], "pages": []}

    pages = []
    for line in (proc.stdout or "").splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            pages.append(json.loads(line))
        except Exception:
            pass
    if not pages and proc.returncode != 0:
        return {"error": (proc.stderr or "scrapy failed")[-300:], "pages": []}
    return {"seed": url, "count": len(pages), "pages": pages}


# ---------------------------------------------------------------------------
if FastAPI:
    app = FastAPI(title="The Brain — scraper", docs_url=None, redoc_url=None)

    @app.get("/health")
    async def health():
        engines = {
            "httpx": httpx is not None,
            "trafilatura": trafilatura is not None,
            "playwright": _has("playwright"),
            "scrapy": _has("scrapy"),
        }
        return {"ok": True, "port": PORT, "engines": engines, "missing": MISSING}

    @app.post("/scrape")
    async def scrape(body: dict = Body(...)):
        url = (body or {}).get("url", "").strip()
        if not _valid(url):
            return JSONResponse({"error": "a valid http(s) url is required"}, status_code=400)
        return await (fetch_rendered(url) if body.get("render") else fetch_static(url))

    @app.post("/fetch_many")
    async def fetch_many_ep(body: dict = Body(...)):
        urls = [u for u in (body or {}).get("urls", []) if _valid(u)][:40]
        if not urls:
            return JSONResponse({"error": "urls[] required"}, status_code=400)
        results = await fetch_many(urls, render=bool(body.get("render")),
                                   concurrency=int(body.get("concurrency", 8)))
        return {"count": len(results), "pages": results}

    @app.post("/crawl")
    async def crawl_ep(body: dict = Body(...)):
        url = (body or {}).get("url", "").strip()
        if not _valid(url):
            return JSONResponse({"error": "a valid http(s) url is required"}, status_code=400)
        # Scrapy is blocking (subprocess); run it off the event loop.
        return await asyncio.to_thread(
            crawl_domain, url,
            int(body.get("max_pages", 25)),
            int(body.get("max_depth", 2)),
            bool(body.get("same_domain", True)))


def _has(mod: str) -> bool:
    try:
        __import__(mod); return True
    except Exception:
        return False


def _valid(url: str) -> bool:
    try:
        p = urlparse(url)
        return p.scheme in ("http", "https") and bool(p.netloc)
    except Exception:
        return False


if __name__ == "__main__":
    if not FastAPI:
        print("FATAL: fastapi/uvicorn not installed. Run: pip install -r requirements.txt",
              file=sys.stderr)
        sys.exit(1)
    if MISSING:
        print(f"  starting with missing optional deps: {', '.join(MISSING)}", file=sys.stderr)
    print(f"  The Brain scraper — http://localhost:{PORT}")
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
