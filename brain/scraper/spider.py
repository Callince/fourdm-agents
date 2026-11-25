#!/usr/bin/env python3
"""
Deep same-domain crawl spider, run as a one-shot subprocess by service.py.

  python3 spider.py <seed_url> <max_pages> <max_depth> <same_domain 0|1>

It BFS-crawls from the seed, follows in-domain links up to the page/depth caps, and
emits one JSON object per page to stdout: {url, title, text, depth}. Text is reduced
to clean main content with trafilatura so what reaches the LLM is signal, not markup.

A fresh subprocess per crawl means Twisted's reactor is never reused — the usual
"ReactorNotRestartable" trap when embedding Scrapy in a long-lived service.
"""
import json
import sys
from urllib.parse import urlparse

try:
    import scrapy
    from scrapy.crawler import CrawlerProcess
    from scrapy.linkextractors import LinkExtractor
except Exception as e:
    print(json.dumps({"error": f"scrapy not installed: {e}"}), file=sys.stderr)
    sys.exit(2)

try:
    import trafilatura
except Exception:
    trafilatura = None


def clean(html: str, url: str) -> str:
    if trafilatura and html:
        try:
            t = trafilatura.extract(html, include_comments=False, favor_recall=True, url=url)
            if t:
                return t
        except Exception:
            pass
    import re
    t = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", html or "", flags=re.S | re.I)
    t = re.sub(r"<[^>]+>", " ", t)
    return re.sub(r"\s+", " ", t).strip()


class SiteSpider(scrapy.Spider):
    name = "brain_site"
    custom_settings = {
        "LOG_ENABLED": False,
        "ROBOTSTXT_OBEY": True,               # be polite by default
        "CONCURRENT_REQUESTS": 8,
        "DOWNLOAD_TIMEOUT": 20,
        "DOWNLOAD_DELAY": 0.25,
        "USER_AGENT": ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                       "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"),
        "RETRY_ENABLED": True, "RETRY_TIMES": 1,
        "AUTOTHROTTLE_ENABLED": True,
    }

    def __init__(self, seed, max_pages, max_depth, same_domain, **kw):
        super().__init__(**kw)
        self.seed = seed
        self.max_pages = int(max_pages)
        self.max_depth = int(max_depth)
        self.same_domain = same_domain == "1"
        self.allowed = urlparse(seed).netloc
        self.seen = set()
        self.count = 0
        self.linker = LinkExtractor()

    def start_requests(self):
        yield scrapy.Request(self.seed, callback=self.parse, meta={"depth": 0})

    def parse(self, response):
        if self.count >= self.max_pages:
            return
        ct = response.headers.get("Content-Type", b"").decode("latin1", "ignore")
        if "html" not in ct.lower():
            return
        depth = response.meta.get("depth", 0)
        self.count += 1
        text = clean(response.text, response.url)
        if text:
            print(json.dumps({
                "url": response.url,
                "title": (response.css("title::text").get() or "").strip()[:300],
                "text": text[:60000],
                "chars": len(text),
                "depth": depth,
            }), flush=True)

        if depth >= self.max_depth or self.count >= self.max_pages:
            return
        for link in self.linker.extract_links(response):
            u = link.url.split("#")[0]
            if u in self.seen:
                continue
            if self.same_domain and urlparse(u).netloc != self.allowed:
                continue
            self.seen.add(u)
            if self.count + len(self.seen) > self.max_pages * 4:
                break
            yield scrapy.Request(u, callback=self.parse, meta={"depth": depth + 1})


def main():
    if len(sys.argv) < 5:
        print(json.dumps({"error": "usage: spider.py url max_pages max_depth same_domain"}),
              file=sys.stderr)
        sys.exit(1)
    seed, max_pages, max_depth, same_domain = sys.argv[1:5]
    proc = CrawlerProcess(settings={"LOG_ENABLED": False})
    proc.crawl(SiteSpider, seed=seed, max_pages=max_pages,
               max_depth=max_depth, same_domain=same_domain)
    proc.start()   # blocks until the crawl finishes


if __name__ == "__main__":
    main()
